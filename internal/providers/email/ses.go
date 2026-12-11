package email

import (
	"context"
	"errors"
	"fmt"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sesv2/types"
	"github.com/aws/smithy-go"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type sesSender struct {
	client                 *sesv2.Client
	from, configurationSet string
}

func NewSESSender(ctx context.Context, region, from, configurationSet string) (Sender, error) {
	cfg, err := awsconfig.LoadDefaultConfig(ctx, awsconfig.WithRegion(region), awsconfig.WithHTTPClient(sendHTTPClient()))
	if err != nil {
		return nil, errors.New("load SES credentials and region")
	}
	if cfg.Region == "" {
		return nil, errors.New("a region is required for Amazon SES")
	}
	return newSESSender(cfg, "", from, configurationSet), nil
}

func newSESSender(cfg aws.Config, endpoint, from, configurationSet string) *sesSender {
	client := sesv2.NewFromConfig(cfg, func(options *sesv2.Options) {
		// A hidden SDK retry can duplicate an email accepted before a timeout.
		options.Retryer = aws.NopRetryer{}
		if endpoint != "" {
			options.BaseEndpoint = aws.String(endpoint)
		}
	})
	return &sesSender{client: client, from: from, configurationSet: configurationSet}
}

func (s *sesSender) Send(ctx context.Context, message domain.EmailMessage, body Body) error {
	_, err := s.SendReceipt(ctx, message, body)
	return err
}

func (s *sesSender) SendReceipt(ctx context.Context, message domain.EmailMessage, body Body) (string, error) {
	text := func(data string) *types.Content {
		return &types.Content{Data: aws.String(data), Charset: aws.String("UTF-8")}
	}
	input := &sesv2.SendEmailInput{
		FromEmailAddress: aws.String(s.from),
		ConfigurationOverrides: &types.ConfigurationOverrides{Tracking: &types.TrackingConfigurationOverrides{
			ClickTrackingEnabled: types.FeatureStatusDisabled, OpenTrackingEnabled: types.FeatureStatusDisabled,
		}},
		Destination: &types.Destination{ToAddresses: []string{message.To}},
		Content: &types.EmailContent{Simple: &types.Message{
			Subject: text(body.Subject), Body: &types.Body{Html: text(body.HTML), Text: text(body.Text)},
		}},
		EmailTags: []types.MessageTag{{Name: aws.String("ductdelta_ref"), Value: aws.String(DeliveryReference(message.IdempotencyKey))}},
	}
	if s.configurationSet != "" {
		input.ConfigurationSetName = aws.String(s.configurationSet)
	}
	output, err := s.client.SendEmail(ctx, input)
	if err != nil {
		var apiErr smithy.APIError
		if errors.As(err, &apiErr) {
			code := apiErr.ErrorCode()
			switch code {
			case "TooManyRequestsException", "LimitExceededException":
				return "", fmt.Errorf("%w (%s)", ErrRetryableSend, code)
			case "AccountSuspendedException", "BadRequestException", "ForbiddenException", "MailFromDomainNotVerifiedException",
				"MessageRejected", "NotFoundException", "SendingPausedException", "AccessDeniedException",
				"InvalidClientTokenId", "SignatureDoesNotMatch", "UnrecognizedClientException":
				return "", fmt.Errorf("%w (%s)", ErrRejectedSend, code)
			}
		}
		return "", providerTransportFailure(err)
	}
	id := aws.ToString(output.MessageId)
	if err := validateReceipt(id); err != nil {
		return "", err
	}
	return id, nil
}
